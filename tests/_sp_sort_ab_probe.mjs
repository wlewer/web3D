/**
 * 重场景（8M 点云）手势期排序策略 A/B（2026-11-26）
 *
 * 只通过 DEV 覆盖 `window.__scForceSortMs` 改「手势期排序间隔」，**不动生产默认**：
 *   A 臂 = 240ms（现状）  B 臂 = 600000ms（手势期不排序）
 * 量四件事（同一构建、交错重复，控制漂移）：
 *   paintHz   = 手势窗口内 WebGL 实际绘制次数 / 秒（__scRenderStat.paints）
 *   p95/max   = rAF 间隔（主线程响应）
 *   >100ms    = 长空窗次数
 *   像素差    = 同一脚本机位下 A/B 截图 meanAbsDiff（画质代价）
 *
 * 用法：node tests/_sp_sort_ab_probe.mjs
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import { PNG } from 'pngjs';

const WEB = 'http://localhost:5173';
const API = 'http://localhost:8000/api/v1';
const SRC_SCENE = '7e461ffb-c992-4e8c-8c59-30e98dadfc73'; // 巨石阵（8M）
const OUT = 'tests/out/sp-sort-ab';
fs.mkdirSync(OUT, { recursive: true });

let token = '';
let sceneId = null;
const api = async (path, opt = {}) => {
  const r = await fetch(`${API}${path}`, { ...opt, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(opt.headers || {}) } });
  const t = await r.text();
  try { return t ? JSON.parse(t) : null; } catch { return t; }
};

const b = await chromium.launch({
  headless: true,
  channel: 'chrome',
  args: ['--use-gl=angle', '--use-angle=d3d11', '--ignore-gpu-blocklist', '--disable-gpu-sandbox', '--window-size=1600,960'],
});
const p = await (await b.newContext({ viewport: { width: 1500, height: 860 } })).newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));

try {
  const lg = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'Admin123456' }) });
  const lj = await lg.json();
  token = lj?.data?.access_token || '';
  if (!token) throw new Error('login failed');
  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await p.evaluate(({ t, u }) => { localStorage.setItem('access_token', t); localStorage.setItem('user_info', JSON.stringify(u || {})); }, { t: token, u: lj?.data?.user });
  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });

  const src = await api(`/scenes/${SRC_SCENE}`);
  const room = (src?.data ?? src)?.room;
  if (!room) throw new Error('no room');
  const created = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-排序AB' }) });
  sceneId = (created?.data ?? created)?.id;
  await api(`/scenes/${sceneId}`, {
    method: 'PUT',
    body: JSON.stringify({
      name: '探针-排序AB', status: 'draft', cruise: null, coverUrl: null, panelCullM: null,
      data: { cards: [] }, instances: [], panels: [], room,
    }),
  });

  await p.goto(`${WEB}/spatial-editor?scene=${sceneId}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 60; i++) {
    if (await p.evaluate((sid) => window.__spDebug?.sceneId === sid && !!window.__spViewer?.current, sceneId)) break;
    await p.waitForTimeout(800);
  }
  for (let i = 0; i < 240; i++) {
    const ok = await p.evaluate(() => { const s = window.__spViewer?.current?.getStats?.(); return !!(s?.loaded && s?.progress >= 100); });
    if (ok) break;
    await p.waitForTimeout(700);
  }
  await p.waitForTimeout(2500);

  // rAF 采集器
  await p.evaluate(() => {
    const w = window;
    w.__ab = { raf: [], on: false };
    const tick = (t) => {
      if (w.__ab.on) {
        const a = w.__ab.raf;
        if (a.length) a[a.length - 1].d = t - a[a.length - 1].t;
        a.push({ t, d: 0 });
        if (a.length > 4000) a.splice(0, 1000);
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });

  const stage = await p.locator('.sc-stage__viewport').boundingBox();
  const cx = stage.x + stage.width * 0.62;
  const cy = stage.y + stage.height * 0.35;

  const runArm = async (arm, sortMs) => {
    await p.evaluate((v) => {
      const w = window;
      w.__scForceSortMs = v;
      w.__scRenderStat = { reasons: {}, total: 0, skipped: 0, locked: 0, paints: 0 };
      w.__ab.raf = [];
      w.__ab.on = true;
    }, sortMs);
    const t0 = Date.now();
    await p.mouse.move(cx, cy);
    await p.mouse.down();
    for (let i = 1; i <= 60; i++) {
      await p.mouse.move(cx + (240 * i) / 60, cy + (12 * i) / 60);
      await p.waitForTimeout(16);
    }
    await p.mouse.up();
    await p.waitForTimeout(350);
    const wall = Date.now() - t0;
    const m = await p.evaluate(() => {
      window.__ab.on = false;
      const ds = window.__ab.raf.map((r) => r.d).filter((d) => d > 0);
      const sorted = [...ds].sort((a, b) => a - b);
      const q = (f) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * f))] : 0);
      const st = window.__scRenderStat ?? {};
      return {
        frames: ds.length,
        med: q(0.5), p95: q(0.95), max: sorted[sorted.length - 1] ?? 0,
        over100: ds.filter((d) => d > 100).length,
        paints: st.paints ?? null, loopTotal: st.total ?? null,
        reasons: st.reasons ?? null,
      };
    });
    return { arm, sortMs, wall, paintHz: m.paints != null ? +(m.paints / (wall / 1000)).toFixed(1) : null, ...m };
  };

  // 交错跑：A/B/A/B
  const rows = [];
  for (let rep = 1; rep <= 2; rep++) {
    rows.push(await runArm(`A${rep}`, 240));
    rows.push(await runArm(`B${rep}`, 600000));
  }

  // 像素对照：同一脚本机位（相机固定，两次截图相隔 1.2s）
  const setPose = async () => {
    await p.evaluate(() => {
      const v = window.__spViewer?.current;
      const cam = v?.getCamera?.(); const oc = v?.getOrbitControls?.();
      if (!cam || !oc) return;
      const t = oc.target.clone();
      cam.position.set(t.x + 18, t.y + 6, t.z + 18);
      cam.lookAt(t); oc.target.copy(t); oc.update();
      cam.updateMatrixWorld(true);
      v.requestRender?.();
    });
  };
  const shot = async (name) => {
    await p.waitForTimeout(1300);
    await p.screenshot({ path: `${OUT}/${name}.png`, clip: { x: stage.x, y: stage.y, width: stage.width, height: stage.height } });
  };
  await p.evaluate(() => { window.__scForceSortMs = 240; });
  await setPose();
  await shot('poseA');
  await p.evaluate(() => { window.__scForceSortMs = 600000; });
  await setPose();
  await shot('poseB');

  const diff = (() => {
    try {
      const A = PNG.sync.read(fs.readFileSync(`${OUT}/poseA.png`));
      const B = PNG.sync.read(fs.readFileSync(`${OUT}/poseB.png`));
      if (A.width !== B.width || A.height !== B.height) return null;
      let sum = 0; let n = 0;
      for (let i = 0; i < A.data.length; i += 4) {
        sum += Math.abs(A.data[i] - B.data[i]) + Math.abs(A.data[i + 1] - B.data[i + 1]) + Math.abs(A.data[i + 2] - B.data[i + 2]);
        n += 3;
      }
      return +(sum / n).toFixed(2);
    } catch { return null; }
  })();

  console.log('\n=== 手势期排序 A/B（巨石阵 8M） ===');
  for (const r of rows) {
    console.log(r.arm.padEnd(3), JSON.stringify({
      paintHz: r.paintHz, paints: r.paints, frames: r.frames, med: +r.med.toFixed(1), p95: +r.p95.toFixed(1),
      max: +r.max.toFixed(1), over100: r.over100, reasons: r.reasons,
    }));
  }
  console.log('PIXEL meanAbsDiff(A240 vs Bnone @同机位) =', diff);
  if (errs.length) console.log('pageerrors:', errs.slice(0, 3));
} catch (e) {
  console.error('PROBE ERROR', e);
} finally {
  if (sceneId) await api(`/scenes/${sceneId}`, { method: 'DELETE' }).catch(() => {});
  await b.close();
}
