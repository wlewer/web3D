/**
 * probe-ply-shrink-e2e.mjs —— PLY 标识单级 meta.json 流式模型「海报揭幕后萎缩一团」取证
 *
 * 背景（2026-10-13 用户报告）：壁炉的客厅(139MB)/建造设计(1.8GB)/NASA火星车(1.35GB)
 *   海报揭开后模型缩成一团（球状模糊/碎屑），不应如此——应按保存镜头取景。
 *   ShowcasePage:607 注释记载过同症状机制：引擎按**增量 bbox** 自动 fit ⇒ 相机漂移。
 *
 * 采集：全程 console（父页+iframe）、定时截图（6/12/20/35/55s）、
 *       iframe 内 m15 骨架/m19 诊断状态时间线、海报揭幕时刻。
 * 输出：tests/out/ply-shrink/<卡片>/{console.log, timeline.json, s*.png}
 *
 * 用法：node tests/probe-ply-shrink-e2e.mjs   （CARDS=壁炉的客厅 可改）
 */
import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const CARDS = (process.env.CARDS || '壁炉的客厅').split(',');
// WB=0 → localStorage['wb:mode']='direct'（引擎原生直渲，无四层调制）做对照实验
const WB = process.env.WB !== '0';
const ROOT = join(process.cwd(), 'tests', 'out', 'ply-shrink');
mkdirSync(ROOT, { recursive: true });

const args = ['--disable-http-cache'];
// NOGPU=1：真·WebGL2（禁用 WebGPU ⇒ LOD 走 quad/GLSL 回落，验证 m27 的 GLSL 四层通道）
if (process.env.NOGPU !== '1') args.push('--enable-unsafe-webgpu', '--enable-features=WebGPUAllowUnsafeAPIs');
else args.push('--disable-features=WebGPU,Vulkan', '--disable-unsafe-webgpu');
if (process.env.REALGPU !== '1') args.push('--use-angle=swiftshader');
const b = await chromium.launch({ headless: true, args });
const T0 = Date.now();

// DIRECT=1：绕过 showcase，直开 viewer26（CONTENT=/static-models/... ，无显式相机 → 引擎自 fit）
const DIRECT = process.env.DIRECT === '1';
const CONTENT = process.env.CONTENT || '/static-models/supersplat/8d5c3046/meta.json';

if (DIRECT) {
  const OUT = join(ROOT, 'direct-' + CONTENT.split('/').slice(-2).join('-').replace(/\.json$/, ''));
  mkdirSync(OUT, { recursive: true });
  const lines = [];
  const page = await b.newPage({ viewport: { width: +(process.env.VW || 1100), height: +(process.env.VH || 700) } });
  page.on('console', (msg) => {
    const txt = `[${((Date.now() - T0) / 1000).toFixed(1)}s][${msg.type()}] ${msg.text()}`;
    lines.push(txt);
    if (/engine|camera|error|warning|wb:|skeleton|parse|decode|GSplat|Sog/i.test(txt)) console.log(txt.slice(0, 180));
  });
  // ★ WB=0 ⇒ 显式 wb=0（m27 亦判定未启用 ⇒ 真·无四层调制的基线对照，此前 wb='' 会让
  //   m27 按默认仍激活，对照实验无效）
  const q = new URLSearchParams({ content: CONTENT, webgl: '', noui: '1', noanim: '1', wb: WB ? '1' : '0' });
  // ★ 显式 bbox fit 相机（等价 showcase 的 fallbackCamera 口径）：壁炉 d7c90b1b bbox 对角 17.45
  if (process.env.CAM === '1') {
    const m = await fetch(`http://127.0.0.1:5173${CONTENT}`).then(r => r.json());
    const mn = m.means.mins, mx = m.means.maxs;
    const c = [(mn[0] + mx[0]) / 2, (mn[1] + mx[1]) / 2, (mn[2] + mx[2]) / 2];
    const he = [(mx[0] - mn[0]) / 2, (mx[1] - mn[1]) / 2, (mx[2] - mn[2]) / 2];
    const half = Math.hypot(...he);
    const dist = half / Math.sin(55 / 2 * Math.PI / 180);
    const dir = [2, 1, 2], dl = Math.hypot(...dir);
    const pos = [c[0] + dir[0] / dl * dist, c[1] + dir[1] / dl * dist, c[2] + dir[2] / dl * dist];
    const dx = pos[0] - c[0], dy = pos[1] - c[1], dz = pos[2] - c[2];
    const dd = Math.hypot(dx, dy, dz) || 1;
    const cam = { position: pos, angles: [Math.asin(-dy / dd) * 180 / Math.PI, Math.atan2(dx, dz) * 180 / Math.PI, 0], distance: dd, fov: 55 };
    q.set('camera', JSON.stringify(cam));
    console.log('CAM =', JSON.stringify(cam).slice(0, 140));
  }
  await page.goto(`http://127.0.0.1:5173/app/supersplat-viewer26/index.html?${q.toString()}`, { waitUntil: 'domcontentloaded' });
  for (const t of [8, 16, 30, 50]) {
    await page.waitForTimeout(t === 8 ? 8000 : (t - (t === 16 ? 8 : t === 30 ? 16 : 30)) * 1000);
    try { writeFileSync(join(OUT, `d${t}s.png`), await page.screenshot({ type: 'png', timeout: 15000 })); } catch { /* */ }
  }
  // ★ 运行时诊断：customAabb + 相机 near/far + textureDimensions + 按 bbox 距离飞相机
  try {
    const diag = await page.evaluate(() => {
      const o = {};
      try {
        const g = window.__wbGlobal?.();
        const app = g?.app;
        if (app) {
          const walk = (e) => {
            try { if (e && e.gsplat && !o.gsplatFound) { o.gsplatFound = true;
              const aabb = e.gsplat.customAabb;
              if (aabb) o.customAabb = { center: [aabb.center.x, aabb.center.y, aabb.center.z].map(v => +v.toFixed(1)), half: [aabb.halfExtents.x, aabb.halfExtents.y, aabb.halfExtents.z].map(v => +v.toFixed(1)) };
              const inst = e.gsplat.instances?.[0];
              if (inst) { o.textureDim = [inst.streams?.textureDimensions?.x, inst.streams?.textureDimensions?.y]; o.numSplats = inst.numSplats; o.shBands = inst.shBands; }
            } } catch (e2) { /* */ }
            const ch = e?.children; if (ch) for (const c of ch) walk(c);
          };
          walk(app.root);
          const cam = app.camera?.camera;
          if (cam) { o.camPos = [cam.entity.getPosition().x, cam.entity.getPosition().y, cam.entity.getPosition().z].map(v => +v.toFixed(1)); o.near = cam.nearClip; o.far = cam.farClip; o.fov = cam.fov; }
        }
      } catch (e) { o.err = e.message; }
      return JSON.stringify(o);
    });
    console.log('DIAG', diag);
    // 按 customAabb 实际尺度飞相机（bbox 中心 + 2.2×halfLen 距离）
    // ★ 2026-10-13 萎缩一团实锤验证：壁炉 99.9% 内容在 ±(6,0.7,25) 盒内，
    //   离群 floaters 撑爆 bbox 到 ±244 ⇒ auto-fit 按 ±244 取景 ⇒ 内容萎缩成团。
    //   CONTENT_BOX=cx,cy,cz,hx,hy,hz 时按内容盒 fit（验证紧致取景是否恢复）。
    await page.evaluate(() => {
      const box = (window.__CONTENT_BOX || '').split(',').map(Number);
      const g = window.__wbGlobal?.();
      let aabb = null;
      const walk = (e) => { try { if (e && e.gsplat && e.gsplat.customAabb) aabb = e.gsplat.customAabb; } catch (e2) { /* */ } const ch = e?.children; if (ch) for (const c of ch) walk(c); };
      if (g?.app) walk(g.app.root);
      if (!aabb) return;
      let c, h;
      if (box.length === 6 && box.every(Number.isFinite)) {
        c = { x: box[0], y: box[1], z: box[2] };
        h = { x: box[3], y: box[4], z: box[5] };
      } else {
        c = aabb.center; h = aabb.halfExtents;
      }
      const hl = Math.hypot(h.x, h.y, h.z) || 1;
      const d = hl * 2.2;
      const pos = [c.x + d * 0.6, c.y + d * 0.45, c.z + d * 0.66];
      const dx = pos[0] - c.x, dy = pos[1] - c.y, dz = pos[2] - c.z;
      const dd = Math.hypot(dx, dy, dz);
      const cam = { position: pos, angles: [Math.asin(-dy / dd) * 180 / Math.PI, Math.atan2(dx, dz) * 180 / Math.PI, 0], distance: dd, fov: 60, mode: 'orbit' };
      window.postMessage({ type: 'restore-camera', camera: JSON.stringify(cam) }, '*');
    });
    await page.waitForTimeout(2500);
    writeFileSync(join(OUT, 'd-flycam.png'), await page.screenshot({ type: 'png', timeout: 15000 }));
    console.log('FLYCAM 截图完成（bbox 适配距离）');
  } catch (e) { console.log('FLYCAM 失败:', e.message); }
  try {
    const st = await page.evaluate(() => {
      const o = {};
      try { o.live = window.__wbLiveSplats?.() ?? null; } catch (e) { o.live = 'err:' + e.message; }
      try { o.fx = window.__wbOctreeFx?.state?.() ?? null; } catch (e) { o.fx = 'err:' + e.message; }
      // 深挖 renderers[0] 内部（提交/instance 计数）
      try {
        const r0 = window.__wbOctreeFx?._state?.renderers?.[0] || null;
        if (r0) {
          const keys = Object.keys(r0).slice(0, 40);
          o.r0keys = keys;
          o.r0num = {};
          for (const k of keys) {
            const v = r0[k];
            if (typeof v === 'number') o.r0num[k] = v;
            else if (v && typeof v === 'object' && typeof v.count === 'number') o.r0num[k + '.count'] = v.count;
            else if (Array.isArray(v)) o.r0num[k + '.len'] = v.length;
          }
        }
      } catch (e) { o.r0err = e.message; }
      return JSON.stringify(o).slice(0, 1200);
    });
    console.log('STATE', st);
  } catch (e) { console.log('STATE 读取失败:', e.message); }
  writeFileSync(join(OUT, 'console.log'), lines.join('\n'));
  console.log('DIRECT DONE →', OUT);
  b.close();
  process.exit(0);
}

for (const KEYWORD of CARDS) {
  const T0 = Date.now();
  const OUT = join(ROOT, KEYWORD);
  mkdirSync(OUT, { recursive: true });
  const lines = [];
  const timeline = [];
  const page = await b.newPage({ viewport: { width: +(process.env.VW || 1100), height: +(process.env.VH || 700) } });
  page.on('console', (msg) => {
    const txt = `[${((Date.now() - T0) / 1000).toFixed(1)}s][${msg.type()}] ${msg.text()}`;
    lines.push(txt);
    if (/Showcase|engine|camera|restoreCamera|bbox|fit|wb:skeleton|wb:path|reveal|海报|四层|萎缩/.test(txt)) {
      console.log(`[${KEYWORD}]`, txt.slice(0, 200));
    }
  });
  page.on('pageerror', (err) => lines.push(`[${((Date.now() - T0) / 1000).toFixed(1)}s][pageerror] ${err.message}`));

  await page.addInitScript((direct) => {
    try { localStorage.setItem('wb:mode', direct ? 'direct' : '1'); } catch (e) { /* */ }
  }, !WB);
  if (process.env.CONTENT_BOX) {
    await page.addInitScript((box) => { window.__CONTENT_BOX = box; }, process.env.CONTENT_BOX);
  }
  // ★ 列表超过 page_size=100 时目标模型可能被挤出——拦截 public 列表，翻两页合并后把目标提到最前
  await page.route('**/api/v1/models/public**', async (route) => {
    try {
      const url = new URL(route.request().url());
      url.searchParams.set('page_size', '100');
      const fetchPage = async (p) => {
        url.searchParams.set('page', String(p));
        const r = await route.fetch({ url: url.toString() });
        return (await r.json())?.data || [];
      };
      const p1 = await fetchPage(1);
      let items = p1;
      if (!p1.some((m) => String(m.name || '').includes(KEYWORD)) && p1.length >= 100) {
        items = p1.concat(await fetchPage(2));
      }
      const idx = items.findIndex((m) => String(m.name || '').includes(KEYWORD));
      if (idx > 0) { const [it] = items.splice(idx, 1); items.unshift(it); }
      const json = { data: items };
      const resp = await route.fetch();
      await route.fulfill({ response: resp, json });
    } catch { await route.continue(); }
  });
  await page.goto('http://127.0.0.1:5173/showcase', { waitUntil: 'domcontentloaded' });
  // ★ 收集引擎 camera:state 广播（取证「流式期间引擎是否自行 refit 漂移」）
  await page.evaluate(() => {
    const w = window;
    w.__camLog = [];
    if (!w.__camHooked) {
      w.__camHooked = true;
      w.addEventListener('message', (ev) => {
        const d = ev && ev.data;
        if (d && d.type === 'camera:state') {
          if (w.__camLog.length < 3) w.__camLog.push({ raw: JSON.stringify(d).slice(0, 300) });
          const p = d.state || d.payload || d;
          const pos = p.position || p.p || null;
          const dist = (typeof p.distance === 'number' ? p.distance : (typeof p.d === 'number' ? p.d : null));
          if (pos || dist != null) w.__camLog.push({ t: Date.now(), pos, dist, tgt: p.target || null });
        }
      });
    }
  });
  // 定位：优先 img[alt]（缩略图加载成功时卡片 innerText 无名字，hasText 会失配）
  const locateCard = () => page.locator('.showcase-card')
    .filter({ has: page.locator(`img[alt*="${KEYWORD}"]`) })
    .or(page.locator('.showcase-card', { hasText: KEYWORD }))
    .first();
  await page.waitForSelector('.showcase-card', { timeout: 25000 }).catch(() => { });
  await page.waitForTimeout(1200);
  // 无限滚动加载：卡片列表分页时目标可能不在首页，逐步滚动直到出现
  let card = locateCard();
  for (let attempt = 0; (await card.count()) === 0 && attempt < 6; attempt++) {
    await page.mouse.wheel(0, 2500);
    await page.waitForTimeout(900);
    card = locateCard();
  }
  if ((await card.count()) === 0) {
    const titles = await page.locator('.showcase-card').allInnerTexts();
    console.log(`[${KEYWORD}] 卡片不存在，现有：`, titles.slice(0, 12).map(s => s.split('\n')[0]));
    await page.close(); continue;
  }
  await card.scrollIntoViewIfNeeded();
  await card.click();
  await page.waitForSelector('.sg-modal-iframe', { timeout: 20000 });
  console.log(`[${KEYWORD}] 已打开`);

  const snap = async (label) => {
    try {
      const f = join(OUT, `${label}.png`);
      const buf = await page.screenshot({ type: 'png', timeout: 15000 });
      writeFileSync(f, buf);
      return buf;
    } catch { return null; }
  };
  const iframeState = async () => {
    try {
      const fr = page.frames().find((f) => /supersplat-viewer26/.test(f.url()));
      if (!fr) return null;
      return await fr.evaluate(() => {
        const o = {};
        try { const sk = window.__wbSkeleton; if (sk?.state) o.sk = sk.state(); } catch (e) { /* */ }
        try { const d = window.__wbDiag; if (d) o.diag = { mode: d.fourLayer?.mode }; } catch (e) { /* */ }
        return o;
      });
    } catch { return null; }
  };

  // 定时采样：状态每 2s，截图按计划表
  const SHOTS = [6, 12, 20, 35, 55];
  for (let t = 0; t < 55; t += 2) {
    await page.waitForTimeout(2000);
    const st = await iframeState();
    if (st) timeline.push({ t: (Date.now() - T0) / 1000, ...st });
    if (SHOTS.includes(t + 2)) await snap(`s${t + 2}s`);
  }
  await snap('s-final');

  // ★ 延迟强制相机实验：55s 后一切稳定，postMessage restore-camera 再设一次机位，
  //   区分「readyHandler 时机太早被覆盖」vs「restore 机制失效」
  try {
    const fr = page.frames().find((f) => /supersplat-viewer26/.test(f.url()));
    if (fr) {
      const res = await fr.evaluate(() => {
        try {
          const c = JSON.parse(new URLSearchParams(location.search).get('camera') || 'null');
          if (!c) return 'no-camera-param';
          window.postMessage({ type: 'restore-camera', content: { position: c.position, target: [0, 0, 0] } }, '*');
          return `posted d~${Math.hypot(...c.position).toFixed(0)}`;
        } catch (e) { return 'err:' + e.message; }
      });
      console.log(`[${KEYWORD}] FORCE-CAM ${res}`);
      await page.waitForTimeout(2500);
      const camNow = await fr.evaluate(() => {
        try {
          const g = window.__wbGlobal?.();
          const ent = g?.camera;              // Entity（m12:142）
          const pos = ent ? ent.getPosition() : null;
          const cm = window.__wbCamMgr?.();
          // 挂 update 计数器（验证 app update 链是否活着）
          if (g?.app && !window.__updCounting) {
            window.__updCounting = true;
            g.app.on('update', () => { window.__updCount = (window.__updCount || 0) + 1; });
          }
          return JSON.stringify({
            entityPos: pos ? [pos.x, pos.y, pos.z].map(v => +v.toFixed(1)) : null,
            cmPose: cm?.camera ? [cm.camera.position.x, cm.camera.position.y, cm.camera.position.z].map(v => +v.toFixed(1)) : null,
            cmDist: cm?.camera?.distance,
            xr: !!g?.app?.xr?.active,
          });
        } catch (e2) { return 'err:' + e2.message; }
      }).catch(() => 'evaluate失败');
      console.log(`[${KEYWORD}] FORCE-CAM camNow=${camNow}`);
      // 2.5s 后读 update 计数（FORCE-CAM 中已挂计数器）
      await page.waitForTimeout(2500);
      const upd = await fr.evaluate(() => window.__updCount ?? 'no-counter').catch(() => 'eval失败');
      const cam2 = await fr.evaluate(() => {
        const g = window.__wbGlobal?.();
        const p = g?.camera?.getPosition();
        return p ? [p.x, p.y, p.z].map(v => +v.toFixed(1)) : null;
      }).catch(() => 'eval失败');
      console.log(`[${KEYWORD}] FORCE-CAM updCount=${upd} entityPos2=${JSON.stringify(cam2)}`);
      await snap('s-forcecam');
    }
  } catch (e) { console.log(`[${KEYWORD}] FORCE-CAM 失败: ${e.message}`); }

  writeFileSync(join(OUT, 'console.log'), lines.join('\n'));
  writeFileSync(join(OUT, 'timeline.json'), JSON.stringify(timeline, null, 2));
  // 相机广播摘要：首/中/尾 + 漂移检测
  try {
    const camLog = await page.evaluate(() => window.__camLog || []);
    const raws = camLog.filter(c => c.raw).slice(0, 3);
    for (const r of raws) console.log(`[${KEYWORD}] RAW ${r.raw}`);
    const dists = camLog.map(c => c.dist).filter(v => typeof v === 'number');
    if (dists.length > 2) {
      console.log(`[${KEYWORD}] dist 序列 n=${dists.length} min=${Math.min(...dists).toFixed(2)} max=${Math.max(...dists).toFixed(2)} 首=${dists[0].toFixed(2)} 尾=${dists[dists.length - 1].toFixed(2)}`);
      const poss = camLog.filter(c => c.pos);
      if (poss.length > 2) {
        console.log(`[${KEYWORD}] pos 首=${JSON.stringify(poss[0].pos.map(v => +v.toFixed(1)))} 尾=${JSON.stringify(poss[poss.length - 1].pos.map(v => +v.toFixed(1)))}`);
      }
      writeFileSync(join(OUT, 'camlog.json'), JSON.stringify(camLog.slice(0, 600), null, 1));
    }
  } catch (e) { console.log(`[${KEYWORD}] camLog 读取失败: ${e.message}`); }
  console.log(`\n===== [${KEYWORD}] 时间线摘要 =====`);
  for (const p of timeline) {
    if (p.sk) console.log(`t=${p.t?.toFixed(0)}s phase=${p.sk.phase} count=${p.sk.count} revealK=${p.sk.revealK} done=${p.sk.done}`);
  }
  await page.close();
}

await b.close();
console.log('DONE');
