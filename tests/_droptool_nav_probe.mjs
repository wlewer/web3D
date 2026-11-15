/**
 * 落点类工具的视角导航 + 落点语义取证（2026-10-29，任务#13）
 *
 * 改了什么：落子标注/落内容面板 两把工具此前 `enableControls=false` 把整台相机冻住
 * （转头、滚轮推拉、右键平移全死），用户只能对一个固定视角盲落点。现在四把顶部工具
 * 都能导航，只在落点类工具里显式关掉 pan（右键按下即落点，pan 会跟它抢）。
 *
 * 要证明的三件事（缺一不可，否则就是「机制生效 ≠ 体验达标」）：
 *   ① 落点工具里相机真的能动（左键拖 140px → 方位角变化）
 *   ② 拖完视角**不会误落点**（panels 数量不变 = >6px 位移守卫生效）
 *   ③ 落点本身仍然可用（右键按下 → panels +1），且探针自己撤销回去，不在用户场景留手尾
 *
 * 用法：node tests/_droptool_nav_probe.mjs
 */
import { chromium } from 'playwright';

const URL = process.env.PROBE_URL ||
  'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';

const logs = [];
const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=d3d11', '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist', '--disable-gpu-sandbox'],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 950 }, deviceScaleFactor: 1 });
page.on('console', (m) => logs.push(m.text()));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));

await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForTimeout(3000);
const quick = page.getByRole('button', { name: /快速登录/ });
if ((await quick.count()) > 0 || page.url().includes('/admin/login')) {
  await quick.first().click({ timeout: 15000 }).catch(() => {});
  for (let i = 0; i < 30; i += 1) {
    await page.waitForTimeout(500);
    if (!page.url().includes('/admin/login')) break;
  }
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
}
for (let i = 0; i < 240; i += 1) {
  await page.waitForTimeout(1000);
  if (logs.some((l) => l.includes('真高斯渐现完成'))) break;
}
await page.waitForTimeout(6000);

const nav = () => page.evaluate(() => {
  const oc = window.__editorControls;
  const d = window.__scGizmo?.doc?.();
  return oc ? {
    enabled: !!oc.enabled,
    enablePan: !!oc.enablePan,
    azimuth: +oc.getAzimuthalAngle().toFixed(4),
    polar: +oc.getPolarAngle().toFixed(4),
    dist: +oc.object.position.distanceTo(oc.target).toFixed(4),
    panels: (d?.panels ?? []).length,
    notes: (d?.notes ?? []).length,
  } : null;
});

/**
 * 相机为什么「不动」有两种完全相反的解释，必须分开测：
 *   A. 控制器被谁关了/锁了（enableRotate / enableZoom / enabled）——编辑器 bug，该修
 *   B. 手势压根没落到 WebGL 画布上（编辑器的面板/海报/展签是**叠在视口上的 DOM**，
 *      OrbitControls 绑在 renderer.domElement；按下落在面板 div 里，OrbitControls 自然收不到）
 * 上一版只读 azimuth，两种情况都是 0 —— 差点把 B 当成 A 去改代码。
 * 这里把开关与「命中的到底是谁」一起打出来，并用原生事件计数证明手势到达画布。
 */
const diag = (px, py) => page.evaluate(([x, y]) => {
  const oc = window.__editorControls;
  const hit = document.elementFromPoint(x, y);
  const canvas = document.querySelector('canvas');
  const cls = (el) => (el ? `${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).join('.') : ''}` : 'null');
  return oc ? {
    enabled: !!oc.enabled,
    enableRotate: !!oc.enableRotate,
    enableZoom: !!oc.enableZoom,
    enablePan: !!oc.enablePan,
    mouseButtons: oc.mouseButtons ? JSON.parse(JSON.stringify(oc.mouseButtons)) : null,
    rotateSpeed: oc.rotateSpeed,
    zoomSpeed: oc.zoomSpeed,
    minPolar: +oc.minPolarAngle.toFixed(3),
    maxPolar: +oc.maxPolarAngle.toFixed(3),
    minDist: +oc.minDistance.toFixed(3),
    maxDist: +oc.maxDistance.toFixed(2),
    hit: cls(hit),
    hitIsCanvas: hit === canvas,
    canvasCount: document.querySelectorAll('canvas').length,
    ocTargetIsCanvas: (() => { try { return (oc.domElement ?? oc._domElement) === canvas; } catch { return null; } })(),
  } : null;
}, [px, py]);

/** 找一个「手势必然到达画布」的采样点：从画面中心向外扫，取第一个命中 canvas 的点 */
const bareCanvasPoint = () => page.evaluate(() => {
  const canvas = document.querySelector('canvas');
  const r = canvas.getBoundingClientRect();
  const pts = [];
  for (const fy of [0.5, 0.3, 0.7, 0.18, 0.82]) {
    for (const fx of [0.5, 0.35, 0.65, 0.22, 0.78, 0.12, 0.88]) {
      pts.push([r.left + r.width * fx, r.top + r.height * fy]);
    }
  }
  for (const [x, y] of pts) {
    if (document.elementFromPoint(x, y) === canvas) return { x, y };
  }
  return null;
});
const settleCam = async (maxMs = 3000) => {
  let prev = (await nav())?.azimuth ?? null;
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) {
    await page.waitForTimeout(150);
    const cur = (await nav())?.azimuth ?? null;
    if (cur != null && prev != null && Math.abs(cur - prev) < 1e-4) return true;
    prev = cur;
  }
  return false;
};

/** 原生手势是否真的到达了画布：在 document 捕获阶段记录 pointerdown/wheel 的第一命中 */
const armEvents = () => page.evaluate(() => {
  if (!window.__ev) {
    window.__ev = [];
    const rec = (e) => {
      window.__ev.push({
        t: Math.round(performance.now()),
        type: e.type,
        hit: e.target ? `${e.target.tagName.toLowerCase()}.${typeof e.target.className === 'string' ? e.target.className.trim().split(/\s+/)[0] : ''}` : 'null',
        btn: e.button ?? -1,
        prevented: !!e.defaultPrevented,
      });
      if (window.__ev.length > 40) window.__ev.shift();
    };
    for (const t of ['pointerdown', 'wheel']) window.addEventListener(t, rec, { capture: true });
  }
  window.__ev.length = 0;
});
const readEvents = () => page.evaluate(() => (window.__ev ?? []).slice());

const box = await page.locator('canvas').first().boundingBox();
if (!box) {
  // 不猜：把现场打出来（上一版这里 box=null 直接崩，什么也没告诉我们）
  console.log('FAIL url=', page.url());
  console.log('FAIL body=', (await page.evaluate(() => document.body.innerText.slice(0, 600))).replace(/\s+/g, ' '));
  console.log('FAIL canvasCount=', await page.locator('canvas').count());
  console.log('FAIL toolbarCount=', await page.locator('.sc-toolbar__tools').count());
  console.log('FAIL console-tail=', JSON.stringify(logs.slice(-25)));
  await page.screenshot({ path: 'D:/HBuilderProjects/web3D/tests/out/droptool-nav-fail.png' }).catch(() => {});
  await browser.close();
  process.exit(2);
}
const cx = box.x + box.width / 2;
const cy = box.y + box.height / 2;

// 探针转了相机就得还回去（相机不进 undo，不主动还原就是给用户留手尾）
const snapCam = () => page.evaluate(() => {
  const oc = window.__editorControls;
  return oc ? { pos: oc.object.position.toArray(), tgt: oc.target.toArray() } : null;
});
const cam0 = await snapCam();
console.log('CAM-0', JSON.stringify(cam0));

/**
 * 切工具并**证明**切到了：Segmented 的 label 是 .sc-sr-only（渲染尺寸 0），点文本等于什么都没点
 * ——上一版就是这么把 select 当成 drop-panel 测的（enablePan 恒 true、azimuth 也会动，
 * 因为 select 本来就能动），数据全废。改为点 .ant-segmented-item 并回读选中项文字。
 */
const toolLabel = async (label) => {
  const tools = page.locator('.sc-toolbar__tools');
  const item = tools.locator('.ant-segmented-item', { hasText: label }).first();
  if (!(await item.count())) { console.log(`TOOL 未找到「${label}」`); return false; }
  await item.click({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(500);
  const selected = (await tools.locator('.ant-segmented-item-selected .sc-sr-only').first().textContent().catch(() => '')).trim();
  console.log(`TOOL switch→「${label}」 选中=「${selected}」`, JSON.stringify(await nav()));
  return selected.includes(label);
};

// 落点必须打在底模表面上：把「当前选中对象的世界位」投影到屏幕（上一版打空白处，
// 只拿到「未能取到落点」提示，测不出落点路径本身）
const surfacePoint = () => page.evaluate(() => {
  const g = window.__scGizmo;
  const cam = g?.cam?.();
  const obj = g?.tc?.object;
  if (!cam || !obj) return null;
  const V = cam.position.constructor;
  const p = obj.getWorldPosition(new V()).project(cam);
  const r = document.querySelector('canvas').getBoundingClientRect();
  if (p.z < -1 || p.z > 1 || Math.abs(p.x) > 0.9 || Math.abs(p.y) > 0.9) return null;
  return { x: r.left + ((p.x + 1) / 2) * r.width, y: r.top + ((1 - p.y) / 2) * r.height };
});

// ── 落内容面板（drop-panel）───────────────────────────────────────────────────
if (await toolLabel('落内容面板')) {
  const before = await nav();
  console.log('PANEL-TOOL state', JSON.stringify(before));

  // 先定「手势能落到画布上」的采样点；中心点若被 DOM 面板盖住，测出的 0 位移是 B 类而非 A 类
  const bp = await bareCanvasPoint();
  console.log('PANEL-TOOL bare-point', JSON.stringify(bp));
  console.log('PANEL-TOOL diag@center', JSON.stringify(await diag(cx, cy)));
  if (bp) console.log('PANEL-TOOL diag@bare', JSON.stringify(await diag(bp.x, bp.y)));
  const gx = bp?.x ?? cx;
  const gy = bp?.y ?? cy;

  // ① 左键拖 140px = 转头
  await settleCam();
  const a0 = (await nav()).azimuth;
  await armEvents();
  await page.mouse.move(gx - 70, gy);
  await page.mouse.down();
  for (let i = 1; i <= 8; i += 1) { await page.mouse.move(gx - 70 + i * 17.5, gy); await page.waitForTimeout(25); }
  await page.mouse.up();
  await settleCam();
  const afterDrag = await nav();
  console.log('PANEL-TOOL after-drag', JSON.stringify({ ...afterDrag, dAzimuth: +(afterDrag.azimuth - a0).toFixed(4) }));
  console.log('PANEL-TOOL drag-events', JSON.stringify(await readEvents()));

  // ② 滚轮推拉 = 距离变化
  const d0 = afterDrag.dist;
  await armEvents();
  await page.mouse.move(gx, gy);
  await page.mouse.wheel(0, -400);
  await page.waitForTimeout(500);
  const afterWheel = await nav();
  console.log('PANEL-TOOL after-wheel', JSON.stringify({ ...afterWheel, dDist: +(afterWheel.dist - d0).toFixed(4) }));
  console.log('PANEL-TOOL wheel-events', JSON.stringify(await readEvents()));

  // ③ 落点仍可用：左键点在底模表面上 → panels +1，随后 Ctrl+Z 复原（不给用户场景留手尾）
  const n0 = afterWheel.panels;
  const sp = await surfacePoint();
  const at = sp ?? { x: cx, y: cy + Math.min(180, box.height / 3) };
  await page.mouse.click(at.x, at.y);
  await page.waitForTimeout(1000);
  const afterPlace = await nav();
  const placed = afterPlace.panels === n0 + 1;
  const toast = (await page.locator('.ant-message').innerText().catch(() => '')).trim().replace(/\s+/g, ' ');
  console.log('PANEL-TOOL place', JSON.stringify({ via: sp ? 'instance-proj' : 'fallback', at, n0, n1: afterPlace.panels, placed, toast }));
  if (placed) {
    for (let i = 0; i < 3 && (await nav()).panels !== n0; i += 1) {
      await page.keyboard.press('Control+z');
      await page.waitForTimeout(700);
    }
    const undone = await nav();
    console.log('PANEL-TOOL undo', JSON.stringify({ panels: undone.panels, restored: undone.panels === n0 }));
  }
}

// ── 落子标注（drop-note）：只验「相机能动」这一条（标注落点语义另有条目在验）────
if (await toolLabel('落子标注')) {
  const bp2 = await bareCanvasPoint();
  console.log('NOTE-TOOL bare-point', JSON.stringify(bp2), 'diag', JSON.stringify(await diag(bp2?.x ?? cx, bp2?.y ?? cy)));
  const nx = bp2?.x ?? cx;
  const ny = bp2?.y ?? cy;
  const before = await nav();
  await settleCam();
  const a0 = before.azimuth;
  await armEvents();
  await page.mouse.move(nx + 60, ny);
  await page.mouse.down();
  for (let i = 1; i <= 8; i += 1) { await page.mouse.move(nx + 60 - i * 15, ny); await page.waitForTimeout(25); }
  await page.mouse.up();
  await settleCam();
  const after = await nav();
  console.log('NOTE-TOOL', JSON.stringify({ ...after, dAzimuth: +(after.azimuth - a0).toFixed(4), panelsUnchanged: after.panels === before.panels }));
  console.log('NOTE-TOOL drag-events', JSON.stringify(await readEvents()));
}

// ── 对照组：回到选择工具，同一个采样点做同一次拖拽 ────────────────────────────
//   没有这条基线，「落点工具动不了」既可能是相机被锁，也可能是那个点压根没命中画布。
if (await toolLabel('选择')) {
  const bp3 = await bareCanvasPoint();
  const st = await nav();
  console.log('SELECT-TOOL', JSON.stringify(st), 'bare-point', JSON.stringify(bp3), 'diag', JSON.stringify(await diag(bp3?.x ?? cx, bp3?.y ?? cy)));
  if (bp3) {
    await settleCam();
    const a0 = (await nav()).azimuth;
    await page.mouse.move(bp3.x - 70, bp3.y);
    await page.mouse.down();
    for (let i = 1; i <= 8; i += 1) { await page.mouse.move(bp3.x - 70 + i * 17.5, bp3.y); await page.waitForTimeout(25); }
    await page.mouse.up();
    await settleCam();
    const after = await nav();
    console.log('SELECT-TOOL after-drag', JSON.stringify({ ...after, dAzimuth: +(after.azimuth - a0).toFixed(4) }));
    const d0 = after.dist;
    await page.mouse.wheel(0, -400);
    await page.waitForTimeout(500);
    const w = await nav();
    console.log('SELECT-TOOL after-wheel', JSON.stringify({ ...w, dDist: +(w.dist - d0).toFixed(4) }));
  }
  console.log('SELECT-TOOL final', JSON.stringify(await nav()));
}

if (cam0) {
  const ok = await page.evaluate((c) => {
    const oc = window.__editorControls;
    if (!oc) return false;
    oc.object.position.fromArray(c.pos);
    oc.target.fromArray(c.tgt);
    oc.update();
    return true;
  }, cam0);
  await page.waitForTimeout(600);
  const camEnd = await snapCam();
  console.log('CAM-RESTORE', JSON.stringify({
    ok,
    drift: camEnd ? +Math.hypot(...camEnd.pos.map((v, i) => v - cam0.pos[i])).toFixed(4) : null,
  }));
}

await browser.close();
